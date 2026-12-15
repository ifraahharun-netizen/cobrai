import { prisma } from "@/lib/prisma";
import { isSyncPaused, parseExemptEmails, SYNC_PAUSE_AFTER_DAYS } from "@/lib/billing/access-rules";

/** Workspaces whose nightly syncs are paused (trial over for 7+ days, not paying). */
export async function syncPausedWorkspaceIds(now = new Date()): Promise<Set<string>> {
    const cutoff = new Date(now.getTime() - SYNC_PAUSE_AFTER_DAYS * 24 * 60 * 60 * 1000);
    const exempt = parseExemptEmails(process.env.BILLING_EXEMPT_EMAILS);
    const rows = await prisma.workspace.findMany({
        where: { trialEndsAt: { lte: cutoff } },
        select: {
            id: true,
            ownerEmail: true,
            trialEndsAt: true,
            stripeSubscriptions: {
                orderBy: { updatedAt: "desc" },
                take: 5,
                select: { status: true, currentPeriodEnd: true, endedAt: true },
            },
        },
    });
    return new Set(
        rows
            .filter((ws) =>
                isSyncPaused({
                    trialEndsAt: ws.trialEndsAt,
                    subscriptions: ws.stripeSubscriptions,
                    ownerEmail: ws.ownerEmail,
                    exemptEmails: exempt,
                    now,
                })
            )
            .map((ws) => ws.id)
    );
}
