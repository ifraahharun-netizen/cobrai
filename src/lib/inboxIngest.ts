import prisma from "@/lib/prisma";
import { isValidEmail, normaliseSubject, threadKeyFor, type InboxChannel } from "@/lib/inbox";

/** "Sam Patel <sam@kitelabs.io>" -> { email, name } */
export function parseAddress(value: unknown): { email: string; name: string | null } {
    const first = Array.isArray(value) ? value[0] : value;
    const text =
        typeof first === "string"
            ? first
            : typeof first === "object" && first
                ? String((first as { email?: string }).email ?? "")
                : "";
    const match = text.match(/^\s*"?([^"<]*)"?\s*<([^>]+)>\s*$/);
    if (match) return { email: match[2].trim().toLowerCase(), name: match[1].trim() || null };
    return { email: text.trim().toLowerCase(), name: null };
}

/** Plain text from an HTML email body, for when no text part was sent. */
export function htmlToText(html: string) {
    return html
        .replace(/<(style|script|head)[^>]*>[\s\S]*?<\/\1>/gi, "")
        .replace(/<br\s*\/?>/gi, "\n")
        .replace(/<\/(p|div|li|tr|h[1-6]|blockquote)>/gi, "\n")
        .replace(/<[^>]+>/g, "")
        .replace(/&nbsp;/gi, " ")
        .replace(/&amp;/gi, "&")
        .replace(/&lt;/gi, "<")
        .replace(/&gt;/gi, ">")
        .replace(/&quot;/gi, '"')
        .replace(/&#39;/gi, "'")
        .replace(/[ \t]+\n/g, "\n")
        .replace(/\n{3,}/g, "\n\n")
        .trim();
}

export type InboundEmail = {
    from: { email: string; name: string | null };
    /** Every address the email was delivered to; the first that matches a workspace wins. */
    to: string[];
    subject: string;
    text: string;
    messageId: string | null;
    inReplyTo: string | null;
    channel: InboxChannel;
};

export type IngestResult =
    | { stored: true }
    | { stored: false; reason: "invalid_address" | "no_workspace" | "duplicate" };

/** Files a received email in the inbox of the workspace it was sent to. */
export async function ingestInboundEmail(email: InboundEmail): Promise<IngestResult> {
    const recipients = email.to.map((address) => address.trim().toLowerCase()).filter(isValidEmail);
    if (!isValidEmail(email.from.email) || recipients.length === 0) {
        return { stored: false, reason: "invalid_address" };
    }

    // Which workspace was this sent to? Only verified domains count, so a
    // workspace can't claim another company's address by typing it in Settings.
    // First its reply subdomain (reply.acme.com), then its own sender or
    // reply-to address on its verified sending domain. If two workspaces match
    // the same address, the email is not filed rather than guessed.
    let workspace: { id: string } | null = null;
    let toEmail = recipients[0];
    for (const address of recipients) {
        const domain = address.split("@")[1];
        const byReplyDomain = await prisma.workspace.findMany({
            where: { replyDomain: { equals: domain, mode: "insensitive" }, replyDomainStatus: { equals: "verified", mode: "insensitive" } },
            select: { id: true },
            take: 2,
        });
        const matches = byReplyDomain.length
            ? byReplyDomain
            : await prisma.workspace.findMany({
                where: {
                    sendingDomain: { equals: domain, mode: "insensitive" },
                    sendingDomainStatus: { equals: "verified", mode: "insensitive" },
                    OR: [
                        { senderEmail: { equals: address, mode: "insensitive" } },
                        { senderReplyTo: { equals: address, mode: "insensitive" } },
                    ],
                },
                select: { id: true },
                take: 2,
            });
        if (matches.length > 1) {
            console.warn("[inbox-ingest] more than one workspace claims", domain);
            continue;
        }
        if (matches.length === 1) {
            workspace = matches[0];
            toEmail = address;
            break;
        }
    }

    if (!workspace) return { stored: false, reason: "no_workspace" };

    if (email.messageId) {
        const existing = await prisma.inboxMessage.findUnique({
            where: { providerMessageId: email.messageId },
            select: { id: true },
        });
        if (existing) return { stored: false, reason: "duplicate" };
    }

    const customer = await prisma.customer.findFirst({
        where: { workspaceId: workspace.id, email: { equals: email.from.email, mode: "insensitive" } },
        select: { id: true },
    });
    // Someone else at the customer's company answering our email: file it in
    // that conversation and on that account, not as a stranger.
    const colleague = customer ? null : await findColleagueThread(workspace.id, email.from.email, email.subject);

    await prisma.inboxMessage.create({
        data: {
            workspaceId: workspace.id,
            customerId: customer?.id ?? colleague?.customerId ?? null,
            threadKey: threadKeyFor(colleague?.customerEmail ?? email.from.email, email.subject),
            direction: "inbound",
            fromEmail: email.from.email,
            fromName: email.from.name?.slice(0, 120) ?? null,
            toEmail,
            subject: email.subject.slice(0, 300),
            bodyText: email.text.slice(0, 50_000),
            providerMessageId: email.messageId,
            inReplyTo: email.inReplyTo,
            status: "received",
            channel: email.channel,
        },
    });

    await markRetentionEmailReplied(workspace.id, email.from.email, email.subject, colleague?.customerId);

    return { stored: true };
}

/** Outcomes that a reply shouldn't replace: better results, or a hard bounce/complaint. */
const KEEP_STATUSES = ["recovered", "retained", "replied", "bounced", "complained"];

/**
 * When a customer replies to a retention email, record it on that email, so
 * Outcomes and the account panel count the reply. Matches the latest email to
 * this customer with the same subject (ignoring "Re:"). Never throws.
 */
async function markRetentionEmailReplied(workspaceId: string, fromEmail: string, subject: string, customerId?: string) {
    try {
        const subjectKey = normaliseSubject(subject);
        if (!subjectKey) return;

        const candidates = await prisma.actionExecution.findMany({
            where: {
                workspaceId,
                repliedAt: null,
                subject: { not: null },
                ...(customerId ? { customerId } : { customer: { email: { equals: fromEmail, mode: "insensitive" } } }),
            },
            orderBy: { createdAt: "desc" },
            take: 25,
            select: { id: true, subject: true, status: true },
        });
        const match = candidates.find((execution) => normaliseSubject(execution.subject ?? "") === subjectKey);
        if (!match) return;

        const now = new Date();
        const becomesReplied = !KEEP_STATUSES.includes(match.status);
        await prisma.actionExecution.update({
            where: { id: match.id },
            data: becomesReplied ? { repliedAt: now, status: "replied", outcomeAt: now } : { repliedAt: now },
        });
    } catch (error) {
        console.warn("[inbox-ingest] could not mark the retention email replied:", error);
    }
}

/** Shared mail providers: two people on gmail.com aren't the same company. */
const SHARED_MAIL_DOMAINS = new Set([
    "gmail.com", "googlemail.com", "outlook.com", "hotmail.com", "hotmail.co.uk", "live.com", "live.co.uk",
    "msn.com", "yahoo.com", "yahoo.co.uk", "icloud.com", "me.com", "mac.com", "aol.com", "proton.me",
    "protonmail.com", "gmx.com", "gmx.de", "mail.com", "zoho.com", "yandex.com", "btinternet.com",
]);

/**
 * A reply from another address at the customer's company (sam@acme.com
 * answering an email we sent to billing@acme.com): the customer we emailed
 * with this subject on that domain. Only when exactly one customer matches.
 */
async function findColleagueThread(
    workspaceId: string,
    fromEmail: string,
    subject: string
): Promise<{ customerId: string; customerEmail: string } | null> {
    try {
        const domain = fromEmail.split("@")[1]?.trim().toLowerCase();
        const subjectKey = normaliseSubject(subject);
        if (!domain || !subjectKey || SHARED_MAIL_DOMAINS.has(domain)) return null;

        const sent = await prisma.actionExecution.findMany({
            where: {
                workspaceId,
                subject: { not: null },
                customer: { email: { endsWith: `@${domain}`, mode: "insensitive" } },
            },
            orderBy: { createdAt: "desc" },
            take: 50,
            select: { subject: true, customerId: true, customer: { select: { email: true } } },
        });

        const matches = new Map<string, string>();
        for (const execution of sent) {
            if (!execution.customerId || !execution.customer?.email) continue;
            if (normaliseSubject(execution.subject ?? "") !== subjectKey) continue;
            matches.set(execution.customerId, execution.customer.email.toLowerCase());
        }
        if (matches.size !== 1) return null;

        const [[customerId, customerEmail]] = [...matches];
        return { customerId, customerEmail };
    } catch (error) {
        console.warn("[inbox-ingest] could not match a colleague's reply:", error);
        return null;
    }
}
