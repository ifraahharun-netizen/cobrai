import { NextResponse } from "next/server";

import { prisma } from "@/lib/prisma";
import { getStripeClient } from "@/lib/stripe";
import {
    CARD_UPDATE_COOLDOWN_MS,
    createCardUpdateSession,
    describeCardUpdateError,
    stripeWriteProblem,
} from "@/lib/stripe-connect/cardUpdate";

import {
    AuthError,
    getWorkspaceFromRequest,
} from "@/lib/auth/getWorkspaceFromRequest";

export const runtime = "nodejs";

function jsonError(
    message: string,
    status = 400,
    code?: string
) {
    return NextResponse.json(
        {
            ok: false,
            error: message,
            ...(code ? { code } : {}),
        },
        { status }
    );
}

function normalizeText(value: unknown) {
    return typeof value === "string"
        ? value.trim()
        : "";
}

function getAppUrl() {
    return (
        process.env.NEXT_PUBLIC_APP_URL ||
        process.env.NEXT_PUBLIC_SITE_URL ||
        "http://localhost:3000"
    ).replace(/\/$/, "");
}

async function createTimelineEvent(args: {
    workspaceId: string;
    customerId: string;

    type: string;
    title: string;
    description?: string;

    severity?: string;
    source?: string;

    metadata?: any;
}) {
    await prisma.accountTimelineEvent.create({
        data: {
            workspaceId: args.workspaceId,
            customerId: args.customerId,

            type: args.type,
            title: args.title,

            description:
                args.description || null,

            severity:
                args.severity || "info",

            source:
                args.source || "automation",

            metadata:
                args.metadata || {},

            createdAt: new Date(),
        },
    });
}

/**
 * Creates a Stripe page where a customer's card can be updated. It does not
 * charge the card or retry an invoice. The route and the "retry_payment" action
 * type keep their old names because stored rows use them.
 */
export async function POST(req: Request) {
    try {
        const { workspaceId } =
            await getWorkspaceFromRequest(req);
        const workspace =
            await prisma.workspace.findUnique({
                where: {
                    id: workspaceId,
                },

                select: {
                    id: true,
                    tier: true,
                    trialEndsAt: true,
                    stripeAccountId: true,
                    stripeScope: true,
                },
            });

        if (!workspace) {
            return jsonError(
                "Workspace not found",
                404
            );
        }

        const hasActiveTrial =
            !!workspace.trialEndsAt &&
            new Date(workspace.trialEndsAt).getTime() > Date.now();

        const canUseRetryPayment =
            workspace.tier === "pro" ||
            hasActiveTrial;

        if (!canUseRetryPayment) {
            return jsonError(
                "Card update links are available on Pro or during trial.",
                403,
                "PRO_FEATURE_REQUIRED"
            );
        }

        const raw =
            await req
                .json()
                .catch(() => null);

        if (
            !raw ||
            typeof raw !== "object"
        ) {
            return jsonError(
                "Invalid request body",
                400
            );
        }

        const customerId =
            normalizeText(
                (raw as any).customerId
            );

        const accountId =
            normalizeText(
                (raw as any).accountId
            );

        if (
            !customerId &&
            !accountId
        ) {
            return jsonError(
                "Missing customerId or accountId",
                400
            );
        }

        let linkedCustomerId:
            | string
            | null =
            customerId || null;

        let accountRiskId:
            | string
            | null =
            null;

        let companyName:
            | string
            | null =
            null;

        if (accountId) {
            const risk =
                await prisma.accountRisk.findFirst(
                    {
                        where: {
                            id: accountId,
                            workspaceId,
                        },

                        include: {
                            customer: {
                                select: {
                                    id: true,
                                    name: true,
                                },
                            },
                        },
                    }
                );

            if (risk) {
                accountRiskId = risk.id;

                linkedCustomerId =
                    risk.customerId ||
                    risk.customer?.id ||
                    linkedCustomerId;

                companyName =
                    risk.customer?.name ||
                    risk.companyName ||
                    null;
            } else {
                // Some lists use the customer id as the account id.
                linkedCustomerId =
                    linkedCustomerId || accountId;
            }
        }

        if (!linkedCustomerId) {
            return jsonError(
                "No linked customer found",
                400
            );
        }

        const customer =
            await prisma.customer.findFirst(
                {
                    where: {
                        id: linkedCustomerId,
                        workspaceId,
                    },

                    select: {
                        id: true,
                        name: true,
                        email: true,
                        mrr: true,
                        status: true,
                        stripeCustomerId: true,
                    },
                }
            );

        if (!customer) {
            return jsonError(
                "Customer not found",
                404
            );
        }

        if (
            !customer.stripeCustomerId
        ) {
            return jsonError(
                "This customer is not linked to Stripe.",
                400,
                "MISSING_STRIPE_CUSTOMER"
            );
        }

        const writeProblem =
            stripeWriteProblem(workspace);

        if (writeProblem || !workspace.stripeAccountId) {
            return jsonError(
                writeProblem?.message ?? "Stripe isn't connected.",
                writeProblem?.status ?? 409,
                writeProblem?.code ?? "STRIPE_NOT_CONNECTED"
            );
        }

        const recentLink =
            await prisma.actionExecution.findFirst({
                where: {
                    workspaceId,

                    customerId:
                        customer.id,

                    actionType:
                        "retry_payment",

                    // The webhook logs failed payments as "retry_payment" on
                    // the "manual" channel; those aren't links we created.
                    channel: "stripe",

                    createdAt: {
                        gte: new Date(
                            Date.now() -
                            CARD_UPDATE_COOLDOWN_MS
                        ),
                    },
                },

                select: {
                    id: true,
                    createdAt: true,
                },
            });

        if (recentLink) {
            return jsonError(
                "A card update link was already created for this customer in the last 15 minutes.",
                429,
                "CARD_UPDATE_RECENTLY_CREATED"
            );
        }

        const stripe =
            getStripeClient();

        const appUrl =
            getAppUrl();

        let portalSession;

        try {
            portalSession =
                await createCardUpdateSession(stripe, {
                    stripeAccount:
                        workspace.stripeAccountId,
                    stripeCustomerId:
                        customer.stripeCustomerId,
                    returnUrl: `${appUrl}/dashboard/accounts-at-risk`,
                });
        } catch (stripeError) {
            const problem =
                describeCardUpdateError(stripeError);

            if (!problem) throw stripeError;

            console.error(
                "CARD UPDATE LINK ERROR:",
                problem.code,
                stripeError
            );

            return jsonError(
                problem.message,
                problem.status,
                problem.code
            );
        }

        const actionExecution =
            await prisma.actionExecution.create(
                {
                    data: {
                        workspaceId,

                        customerId:
                            customer.id,

                        accountRiskId,

                        actionType:
                            "retry_payment",

                        channel:
                            "stripe",

                        title:
                            companyName
                                ? `${companyName} card update link`
                                : `${customer.name || "Customer"} card update link`,

                        subject:
                            "Card update link",

                        body:
                            "Stripe card update link created. No card was charged.",

                        status:
                            "pending",

                        metadata:
                            {
                                customerEmail:
                                    customer.email,

                                customerStatus:
                                    customer.status,

                                mrr:
                                    customer.mrr,

                                stripeCustomerId:
                                    customer.stripeCustomerId,

                                portalSessionId:
                                    portalSession.id,

                                source:
                                    "dashboard",
                            } as any,
                    },
                }
            );


        await prisma.actionOutcomeSnapshot.create({
            data: {
                workspaceId,
                actionExecutionId: actionExecution.id,
                mrrBefore: customer.mrr ?? null,
                retainedRevenueMinor: null,
                paymentRecovered: false,
                outcomeLabel: "card_update_link_created",
                metadata: {
                    stripeCustomerId: customer.stripeCustomerId,
                    portalSessionId: portalSession.id,
                    source: "dashboard",
                } as any,
            },
        });

        await createTimelineEvent({
            workspaceId,
            customerId:
                customer.id,

            type:
                "billing_recovery_started",

            title:
                "Card update link created",

            description:
                "Cobrai created a Stripe page to update this customer's card. No card was charged.",

            severity:
                "warning",

            source:
                "automation",

            metadata: {
                actionExecutionId:
                    actionExecution.id,

                stripeCustomerId:
                    customer.stripeCustomerId,

                portalSessionId:
                    portalSession.id,

                customerEmail:
                    customer.email,

                mrr:
                    customer.mrr,
            },
        });

        await prisma.accountRisk.updateMany(
            {
                where: {
                    customerId:
                        customer.id,

                    workspaceId,
                },

                data: {
                    updatedAt:
                        new Date(),
                },
            }
        );

        return NextResponse.json({
            ok: true,

            message:
                "Stripe card update link created.",

            url: portalSession.url,
        });
    } catch (e: any) {
        if (e instanceof AuthError) {
            return jsonError(
                e.message,
                e.status
            );
        }

        console.error(
            "CARD UPDATE LINK ERROR:",
            e
        );

        return NextResponse.json(
            {
                ok: false,
                error:
                    "Failed to create the card update link",
            },
            {
                status: 500,
            }
        );
    }
}