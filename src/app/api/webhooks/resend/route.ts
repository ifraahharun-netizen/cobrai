import { NextRequest, NextResponse } from "next/server";
import { Resend } from "resend";

import { prisma } from "@/lib/prisma";
import { fileReceivedEmail, verifyResendWebhook } from "@/lib/resendWebhook";

/** Results that a late delivery or open event must not overwrite. */
const SETTLED = new Set(["recovered", "retained", "replied", "bounced", "complained", "failed"]);

export async function POST(req: NextRequest) {
    try {
        const secret = process.env.RESEND_WEBHOOK_SECRET;
        const apiKey = process.env.RESEND_API_KEY;

        if (!secret || !apiKey) {
            console.error("Resend webhook: RESEND_WEBHOOK_SECRET or RESEND_API_KEY is not set");
            return NextResponse.json(
                { ok: false, error: "Webhook not configured" },
                { status: 503 }
            );
        }

        const resend = new Resend(apiKey);
        const rawBody = await req.text();

        // Resend signs webhooks with Svix (svix-id / svix-timestamp / svix-signature).
        const event = verifyResendWebhook(resend, req.headers, rawBody, secret);

        if (!event) {
            return NextResponse.json(
                { ok: false, error: "Invalid signature" },
                { status: 401 }
            );
        }

        // Customer emails received on a workspace's reply domain go to the inbox.
        if (event.type === "email.received") {
            const result = await fileReceivedEmail(resend, event);
            return NextResponse.json({ ok: true, ...result });
        }

        const body = JSON.parse(rawBody);

        const eventType = body.type;
        const data = body.data || {};

        // One email gets several events (delivered, opened, clicked), so dedupe
        // on Resend's per-event delivery id rather than the email id.
        const providerEventId =
            req.headers.get("svix-id") ||
            `${eventType}:${data.email_id || data.id}`;

        const existing = await prisma.providerEvent.findUnique({
            where: {
                externalId: providerEventId,
            },
        });

        if (existing) {
            return NextResponse.json({
                ok: true,
                duplicate: true,
            });
        }

        await prisma.providerEvent.create({
            data: {
                provider: "resend",
                externalId: providerEventId,
                type: eventType,
                payload: body,
                processedAt: new Date(),
            },
        });

        const emailId =
            data.email_id ||
            data.emailId ||
            data.id;

        if (!emailId) {
            return NextResponse.json({
                ok: true,
                skipped: "No email ID",
            });
        }

        const execution = await prisma.actionExecution.findFirst({
            where: {
                providerMessageId: emailId,
            },
            include: {
                customer: true,
            },
        });

        if (!execution) {
            return NextResponse.json({
                ok: true,
                skipped: "No matching execution",
            });
        }

        const customerId = execution.customerId;
        const workspaceId = execution.workspaceId;

        if (!customerId || !workspaceId) {
            return NextResponse.json({
                ok: true,
                skipped: "Missing customer/workspace",
            });
        }

        if (eventType === "email.opened") {
            await prisma.actionExecution.update({
                where: {
                    id: execution.id,
                },
                data: {
                    openedAt: new Date(),
                    ...(SETTLED.has(execution.status) ? {} : { status: "opened" }),
                },
            });

            await prisma.actionOutcomeSnapshot.create({
                data: {
                    workspaceId,
                    actionExecutionId: execution.id,
                    wasOpened: true,
                    outcomeLabel: "email_opened",
                    metadata: {
                        providerEventId,
                        emailId,
                    } as any,
                },
            });

            await prisma.accountTimelineEvent.create({
                data: {
                    workspaceId,
                    customerId,
                    type: "reengagement_email_opened",
                    title: "Customer opened outreach email",
                    description:
                        "The customer opened the retention email shortly after delivery.",
                    severity: "success",
                    source: "resend",
                    providerEventId,
                    metadata: {
                        emailId,
                    },
                },
            });
        }

        if (eventType === "email.clicked") {
            await prisma.actionExecution.update({
                where: {
                    id: execution.id,
                },
                data: {
                    clickedAt: new Date(),
                    ...(SETTLED.has(execution.status) ? {} : { status: "clicked" }),
                },
            });

            await prisma.actionOutcomeSnapshot.create({
                data: {
                    workspaceId,
                    actionExecutionId: execution.id,
                    wasClicked: true,
                    outcomeLabel: "email_clicked",
                    metadata: {
                        providerEventId,
                        emailId,
                    } as any,
                },
            });

            await prisma.accountTimelineEvent.create({
                data: {
                    workspaceId,
                    customerId,
                    type: "email_clicked",
                    title: "Customer clicked retention email",
                    description:
                        "The customer interacted with a retention email CTA.",
                    severity: "success",
                    source: "resend",
                    providerEventId,
                    metadata: {
                        emailId,
                    },
                },
            });
        }

        // Events can arrive out of order: never step back from opened or clicked.
        if (eventType === "email.delivered" && execution.status === "sent") {
            await prisma.actionExecution.update({
                where: {
                    id: execution.id,
                },
                data: {
                    status: "delivered",
                },
            });
        }

        if (eventType === "email.bounced") {
            await prisma.actionExecution.update({
                where: {
                    id: execution.id,
                },
                data: {
                    status: "bounced",
                    outcomeAt: new Date(),
                },
            });

            await prisma.actionOutcomeSnapshot.create({
                data: {
                    workspaceId,
                    actionExecutionId: execution.id,
                    outcomeLabel: "email_bounced",
                    metadata: {
                        providerEventId,
                        emailId,
                    } as any,
                },
            });

            await prisma.accountTimelineEvent.create({
                data: {
                    workspaceId,
                    customerId,
                    type: "email_bounced",
                    title: "Retention email bounced",
                    description:
                        "The retention email could not be delivered to the customer.",
                    severity: "danger",
                    source: "resend",
                    providerEventId,
                    metadata: {
                        emailId,
                    },
                },
            });
        }

        return NextResponse.json({
            ok: true,
        });
    } catch (error) {
        console.error("RESEND WEBHOOK ERROR:", error);

        return NextResponse.json(
            {
                ok: false,
                error: "Webhook processing failed",
            },
            { status: 500 }
        );
    }
}