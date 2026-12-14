import { NextResponse } from "next/server";
import { Resend } from "resend";
import prisma from "@/lib/prisma";
import { AuthError, getWorkspaceFromRequest } from "@/lib/auth/getWorkspaceFromRequest";
import { ratelimit } from "@/lib/rateLimit";
import { replyToAddressFor } from "@/lib/replyDomain";
import { isValidEmail, threadKeyFor } from "@/lib/inbox";
import { sanitizeEmailHtml } from "@/lib/emailHtml";
import { addContactToAccounts } from "@/lib/inboxAccounts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_BODY = 10_000;
// New emails a workspace can start from the Inbox in a day. Replies don't count.
const DAILY_LIMIT = 100;

function deliveryEnabled() {
    return process.env.EMAIL_DELIVERY_ENABLED === "true" && Boolean(process.env.RESEND_API_KEY);
}

/**
 * Compose in the Inbox: a new email to any address, from the workspace's
 * verified sending domain. Replies come back to the reply domain and land in
 * the same conversation. With addToAccounts, the recipient becomes an account.
 */
export async function POST(req: Request) {
    try {
        const { workspaceId } = await getWorkspaceFromRequest(req);

        const { success } = await ratelimit.limit(`inbox-compose:${workspaceId}`);
        if (!success) {
            return NextResponse.json({ error: "Too many emails. Please try again shortly." }, { status: 429 });
        }

        const raw = (await req.json().catch(() => null)) as Record<string, unknown> | null;
        const to = typeof raw?.to === "string" ? raw.to.trim().toLowerCase().slice(0, 254) : "";
        const name = typeof raw?.name === "string" ? raw.name : null;
        const subject = typeof raw?.subject === "string" ? raw.subject.replace(/[\r\n]+/g, " ").trim().slice(0, 180) : "";
        const body = typeof raw?.body === "string" ? raw.body.trim() : "";
        const html = typeof raw?.html === "string" ? sanitizeEmailHtml(raw.html) || null : null;
        const addToAccounts = raw?.addToAccounts === true;

        if (!isValidEmail(to)) return NextResponse.json({ error: "Enter a valid email address." }, { status: 400 });
        if (!subject) return NextResponse.json({ error: "Add a subject." }, { status: 400 });
        if (!body) return NextResponse.json({ error: "Add a message before sending." }, { status: 400 });
        if (body.length > MAX_BODY) {
            return NextResponse.json({ error: `Message is too long (max ${MAX_BODY} characters).` }, { status: 400 });
        }

        const workspace = await prisma.workspace.findUnique({
            where: { id: workspaceId },
            select: {
                name: true,
                senderName: true,
                senderEmail: true,
                senderReplyTo: true,
                sendingDomainStatus: true,
                replyDomain: true,
                replyDomainStatus: true,
            },
        });
        if (!workspace) return NextResponse.json({ error: "Workspace not found" }, { status: 404 });

        const senderEmail = workspace.senderEmail?.trim() || "";
        const verified = String(workspace.sendingDomainStatus || "").toLowerCase() === "verified";
        // Unlike a reply, a new email isn't saved unsent: there'd be nothing to come back to.
        if (!senderEmail || !verified) {
            return NextResponse.json(
                { error: "Verify your sending domain in Integrations → Resend before sending new emails." },
                { status: 409 }
            );
        }
        if (!deliveryEnabled()) {
            return NextResponse.json({ error: "Email delivery is turned off (EMAIL_DELIVERY_ENABLED)." }, { status: 409 });
        }

        const since = new Date(Date.now() - 24 * 3600_000);
        const sentToday = await prisma.inboxMessage.count({
            where: { workspaceId, direction: "outbound", inReplyTo: null, subject: { not: { startsWith: "Re:" } }, createdAt: { gte: since } },
        });
        if (sentToday >= DAILY_LIMIT) {
            return NextResponse.json(
                { error: `You've started ${DAILY_LIMIT} new emails today. Try again tomorrow, or reply to an existing conversation.` },
                { status: 429 }
            );
        }

        const account = addToAccounts
            ? await addContactToAccounts(workspaceId, to, name)
            : await prisma.customer.findFirst({
                where: { workspaceId, email: { equals: to, mode: "insensitive" } },
                select: { id: true, name: true },
            });

        const senderName = workspace.senderName?.trim() || workspace.name || "Cobrai";
        const replyTo = replyToAddressFor(workspace);

        let status: "sent" | "failed" = "failed";
        let providerMessageId: string | null = null;
        let notice: string | null = null;
        try {
            const resend = new Resend(process.env.RESEND_API_KEY);
            const result = await resend.emails.send({
                from: `${senderName} <${senderEmail}>`,
                to,
                subject,
                text: body,
                ...(html ? { html } : {}),
                ...(replyTo ? { replyTo } : {}),
            });
            if (result.error) {
                notice = result.error.message || "The email provider rejected the message.";
            } else {
                status = "sent";
                providerMessageId = result.data?.id ?? null;
            }
        } catch (error) {
            notice = error instanceof Error ? error.message : "Sending failed.";
        }

        const threadKey = threadKeyFor(to, subject);
        // Kept even when it failed, so "Send again" can retry it from the conversation.
        const message = await prisma.inboxMessage.create({
            data: {
                workspaceId,
                customerId: account?.id ?? null,
                threadKey,
                direction: "outbound",
                fromEmail: senderEmail,
                fromName: senderName,
                toEmail: to,
                subject,
                bodyText: body,
                bodyHtml: html,
                providerMessageId,
                status,
                channel: "cobrai",
            },
            select: { id: true },
        });

        return NextResponse.json({
            ok: status === "sent",
            status,
            notice,
            threadKey,
            messageId: message.id,
            account: account ? { id: account.id, name: account.name } : null,
        });
    } catch (error) {
        if (error instanceof AuthError) return NextResponse.json({ error: error.message }, { status: error.status });
        console.error("Inbox compose failed", error);
        return NextResponse.json({ error: "Could not send the email." }, { status: 500 });
    }
}
