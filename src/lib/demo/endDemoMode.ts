import { prisma } from "@/lib/prisma";

/**
 * Ends demo mode once the workspace has real customers, and removes its demo
 * records. Called after a successful Stripe or HubSpot sync; does nothing if
 * the workspace is already live or the sync brought in no customers.
 * Everything here is limited to this one workspace.
 */
export async function endDemoMode(workspaceId: string): Promise<boolean> {
    const workspace = await prisma.workspace.findUnique({
        where: { id: workspaceId },
        select: { demoMode: true },
    });
    if (!workspace?.demoMode) return false;

    const realCustomer = await prisma.customer.findFirst({
        where: { workspaceId, isDemo: false },
        select: { id: true },
    });
    if (!realCustomer) return false;

    return prisma.$transaction(async (tx) => {
        // Only one of two syncs finishing together gets past this.
        const { count } = await tx.workspace.updateMany({
            where: { id: workspaceId, demoMode: true },
            data: { demoMode: false, demoClearedAt: new Date() },
        });
        if (count !== 1) return false;

        // Deepest children first.
        await tx.actionExecution.deleteMany({ where: { workspaceId, isDemo: true } });
        await tx.planEvent.deleteMany({ where: { isDemo: true, run: { plan: { workspaceId } } } });
        await tx.planRun.deleteMany({ where: { isDemo: true, plan: { workspaceId } } });
        await tx.retentionAction.deleteMany({ where: { isDemo: true, plan: { workspaceId } } });
        await tx.retentionPlan.deleteMany({ where: { workspaceId, isDemo: true } });
        // Insights saved so far describe the demo data.
        await tx.insightRun.deleteMany({ where: { workspaceId } });
        await tx.accountRisk.deleteMany({ where: { workspaceId, isDemo: true } });
        await tx.action.deleteMany({ where: { workspaceId, isDemo: true } });
        await tx.invoice.deleteMany({ where: { workspaceId, isDemo: true } });
        await tx.event.deleteMany({ where: { workspaceId, isDemo: true } });
        await tx.customer.deleteMany({ where: { workspaceId, isDemo: true } });
        // Takes the demo MRR history with it.
        await tx.stripeCustomer.deleteMany({ where: { workspaceId, stripeId: { startsWith: "demo_stripe_" } } });
        return true;
        // Prisma's 5s default is too tight for a large demo dataset.
    }, { maxWait: 10_000, timeout: 30_000 });
}
