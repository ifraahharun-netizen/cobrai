import { getUsage } from "@/lib/usage/current";
import { NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import prisma from "@/lib/prisma";
import { isDemoForced } from "@/lib/demo/forceDemo";
import { AuthError, getWorkspaceFromRequest } from "@/lib/auth/getWorkspaceFromRequest";
import { buildThreads, demoThreads, normaliseChannel, threadKeyFor, type InboxMessageView } from "@/lib/inbox";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Row = InboxMessageView & {
    threadKey: string;
    customerId: string | null;
    customerName: string | null;
    archived?: boolean;
};

const PAGE_MESSAGES = 500;
const PAGE_RETENTION = 200;
const MAX_PAGES = 20;

/** Retention email statuses that mean it didn't reach the customer. */
const FAILED_EMAIL_STATUSES = ["failed", "bounced", "complained"];

function failureReasonFor(status: string) {
    if (status === "bounced") return "Bounced: this address couldn't receive it. Check the customer's email on their account.";
    if (status === "complained") return "The customer marked it as spam.";
    return null;
}

/** True when the inbox table hasn't been created yet (migration not applied). */
function isMissingTable(error: unknown) {
    return error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2021";
}

export async function GET(req: Request) {
    try {
        const { workspaceId } = await getWorkspaceFromRequest(req);

        // "Load older": each page is another PAGE_MESSAGES inbox emails and
        // PAGE_RETENTION retention emails, newest first.
        const pages = Math.min(Math.max(Number(new URL(req.url).searchParams.get("pages")) || 1, 1), MAX_PAGES);

        const workspace = await prisma.workspace.findUnique({
            where: { id: workspaceId },
            select: { demoMode: true, senderEmail: true, senderName: true, name: true },
        });

        if (!workspace) return NextResponse.json({ error: "Workspace not found" }, { status: 404 });

        if (workspace.demoMode || isDemoForced()) {
            return NextResponse.json({
                source: "demo",
                threads: demoThreads(),
                setupRequired: false,
                sender: { name: "Customer Success", company: workspace.name || "Your company" },
            });
        }

        const senderEmail = workspace.senderEmail || "";
        const senderName = workspace.senderName || workspace.name || "Cobrai";

        // Retention emails Cobrai sent.
        const executions = await prisma.actionExecution.findMany({
            where: { workspaceId, subject: { not: null }, body: { not: null } },
            orderBy: { createdAt: "desc" },
            take: PAGE_RETENTION * pages,
            select: {
                id: true,
                subject: true,
                body: true,
                status: true,
                provider: true,
                sentAt: true,
                createdAt: true,
                openedAt: true,
                clickedAt: true,
                customerId: true,
                customer: { select: { name: true, email: true } },
            },
        });

        const rows: Row[] = [];
        let hasMore = executions.length === PAGE_RETENTION * pages;

        for (const execution of executions) {
            const to = execution.customer?.email;
            if (!to || !execution.subject) continue;

            rows.push({
                id: `retention-${execution.id}`,
                threadKey: threadKeyFor(to, execution.subject),
                customerId: execution.customerId,
                customerName: execution.customer?.name ?? null,
                direction: "outbound",
                source: "retention",
                channel: normaliseChannel(execution.provider) ?? "cobrai",
                fromEmail: senderEmail,
                fromName: senderName,
                toEmail: to,
                subject: execution.subject,
                bodyText: execution.body ?? "",
                createdAt: (execution.sentAt ?? execution.createdAt).toISOString(),
                // Bounced or complained emails never reached the customer, and dry runs
                // (sending turned off) were never sent at all.
                status: execution.provider === "dry_run"
                    ? "not_sent"
                    : FAILED_EMAIL_STATUSES.includes(execution.status)
                      ? "failed"
                      : "sent",
                failureReason: failureReasonFor(execution.status),
                read: true,
                openedAt: execution.openedAt?.toISOString() ?? null,
                clickedAt: execution.clickedAt?.toISOString() ?? null,
            });
        }

        // Replies received and replies sent from the inbox.
        let setupRequired = false;

        try {
            const messages = await prisma.inboxMessage.findMany({
                where: { workspaceId },
                orderBy: { createdAt: "desc" },
                take: PAGE_MESSAGES * pages,
                include: { customer: { select: { name: true } } },
            });
            if (messages.length === PAGE_MESSAGES * pages) hasMore = true;

            for (const message of messages) {
                rows.push({
                    id: message.id,
                    threadKey: message.threadKey,
                    customerId: message.customerId,
                    customerName: message.customer?.name ?? null,
                    direction: message.direction === "inbound" ? "inbound" : "outbound",
                    source: "inbox",
                    fromEmail: message.fromEmail,
                    fromName: message.fromName,
                    toEmail: message.toEmail,
                    subject: message.subject,
                    bodyText: message.bodyText,
                    bodyHtml: message.bodyHtml,
                    createdAt: message.createdAt.toISOString(),
                    // Bounced or complained replies show as failed, with the reason.
                    status: FAILED_EMAIL_STATUSES.includes(message.status)
                        ? "failed"
                        : message.status === "delivered" ? "sent" : message.status,
                    delivery:
                        message.status === "delivered" || message.status === "bounced" || message.status === "complained"
                            ? message.status
                            : null,
                    failureReason: failureReasonFor(message.status),
                    openedAt: message.openedAt?.toISOString() ?? null,
                    clickedAt: message.clickedAt?.toISOString() ?? null,
                    channel: normaliseChannel(message.channel),
                    read: Boolean(message.readAt) || message.direction !== "inbound",
                    archived: Boolean(message.archivedAt),
                });
            }
        } catch (error) {
            if (!isMissingTable(error)) throw error;
            setupRequired = true;
        }

        // Conversations deleted forever: drop everything up to that moment. A
        // message after it starts the conversation afresh.
        let visibleRows = rows;
        if (!setupRequired) {
            try {
                const purged = await prisma.inboxThreadState.findMany({
                    where: { workspaceId, purgedAt: { not: null } },
                    select: { threadKey: true, purgedAt: true },
                });
                if (purged.length) {
                    const cutoff = new Map(purged.map((state) => [state.threadKey, state.purgedAt!.getTime()]));
                    visibleRows = rows.filter((row) => {
                        const at = cutoff.get(row.threadKey);
                        return at === undefined || new Date(row.createdAt).getTime() > at;
                    });
                }
            } catch (error) {
                if (!isMissingTable(error)) throw error;
            }
        }

        const threads = buildThreads(visibleRows);

        // Starred, archived and binned conversations.
        if (!setupRequired) {
            try {
                const states = await prisma.inboxThreadState.findMany({
                    where: {
                        workspaceId,
                        OR: [{ starredAt: { not: null } }, { archivedAt: { not: null } }, { deletedAt: { not: null } }],
                    },
                    select: { threadKey: true, starredAt: true, archivedAt: true, deletedAt: true },
                });
                const byKey = new Map(states.map((state) => [state.threadKey, state]));
                for (const thread of threads) {
                    const state = byKey.get(thread.key);
                    thread.starred = Boolean(state?.starredAt);
                    // Archived until a message arrives after it was archived.
                    if (state?.archivedAt) {
                        thread.archived = new Date(thread.lastAt).getTime() <= state.archivedAt.getTime();
                    }
                    // In the Bin until a message arrives after it was deleted, so a
                    // customer's new reply is never missed.
                    if (state?.deletedAt) {
                        thread.deleted = new Date(thread.lastAt).getTime() <= state.deletedAt.getTime();
                    }
                }
            } catch (error) {
                if (!isMissingTable(error)) throw error;
                setupRequired = true;
            }
        }

        // Account details for the side panel.
        const customerIds = [...new Set(threads.map((t) => t.customerId).filter((id): id is string => Boolean(id)))];
        const customers = customerIds.length
            ? await prisma.customer.findMany({
                where: { workspaceId, id: { in: customerIds } },
                select: {
                    id: true, name: true, email: true, plan: true, seats: true, mrr: true, status: true,
                    healthScore: true, riskScore: true, lastActiveAt: true, createdAt: true, website: true,
                },
            })
            : [];
        const accounts = new Map(customers.map((c) => [c.id, c]));

        // Retention context for the side panel: risk reasons, unpaid invoices and recent outreach.
        const [risks, unpaidInvoices, recentExecutions] = customerIds.length
            ? await Promise.all([
                prisma.accountRisk.findMany({
                    where: { workspaceId, customerId: { in: customerIds } },
                    orderBy: { riskScore: "desc" },
                    select: { customerId: true, reasonLabel: true, previousRiskScore: true },
                }),
                prisma.invoice.findMany({
                    where: { workspaceId, customerId: { in: customerIds }, status: { in: ["failed", "open"] }, paidAt: null },
                    select: { customerId: true, amount: true },
                }),
                prisma.actionExecution.findMany({
                    where: { workspaceId, customerId: { in: customerIds } },
                    orderBy: { createdAt: "desc" },
                    take: 300,
                    select: {
                        customerId: true, title: true, subject: true, actionType: true, status: true,
                        sentAt: true, createdAt: true, openedAt: true, repliedAt: true,
                    },
                }),
            ])
            : [[], [], []];

        const usage = await getUsage(workspaceId);

        // Customer.mrr and Invoice.amount are MINOR units; the panel shows pounds.
        const toMajor = (value: number) => Math.round(value) / 100;

        for (const thread of threads) {
            const c = thread.customerId ? accounts.get(thread.customerId) : undefined;
            thread.account = c
                ? {
                    id: c.id,
                    name: c.name,
                    email: c.email,
                    plan: c.plan,
                    seats: c.seats,
                    mrr: toMajor(Number(c.mrr || 0)),
                    status: c.status,
                    healthScore: c.healthScore,
                    riskScore: c.riskScore,
                    lastActiveAt: c.lastActiveAt?.toISOString() ?? null,
                    customerSince: c.createdAt.toISOString(),
                    website: c.website,
                    riskReasons: [...new Set(risks.filter((r) => r.customerId === c.id).map((r) => r.reasonLabel))].slice(0, 3),
                    previousRiskScore: risks.find((r) => r.customerId === c.id)?.previousRiskScore ?? null,
                    activeDays30d: usage.get(c.id)?.activeDays30d ?? null,
                    unpaid: unpaidInvoices
                        .filter((invoice) => invoice.customerId === c.id)
                        .reduce(
                            (sum, invoice) => ({ count: sum.count + 1, amount: sum.amount + toMajor(Number(invoice.amount || 0)) }),
                            { count: 0, amount: 0 }
                        ),
                    recentActions: recentExecutions
                        .filter((execution) => execution.customerId === c.id)
                        .slice(0, 3)
                        .map((execution) => ({
                            title: execution.title || execution.subject || execution.actionType.replace(/_/g, " "),
                            at: (execution.sentAt ?? execution.createdAt).toISOString(),
                            status: FAILED_EMAIL_STATUSES.includes(execution.status) ? "failed" : execution.status,
                            opened: Boolean(execution.openedAt),
                            replied: Boolean(execution.repliedAt),
                        })),
                }
                : null;
        }

        return NextResponse.json({
            source: "live",
            threads,
            setupRequired,
            hasMore,
            pages,
            // Who replies are from, for Claude's reply writer.
            sender: { name: senderName, company: workspace.name || senderName },
        });
    } catch (error) {
        // Signed out or no workspace: say so, rather than a server error.
        if (error instanceof AuthError) {
            return NextResponse.json({ error: error.message }, { status: error.status });
        }
        console.error("Inbox load failed", error);
        return NextResponse.json({ error: "Could not load the inbox." }, { status: 500 });
    }
}
