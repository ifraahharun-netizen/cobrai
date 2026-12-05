import { prisma } from "@/lib/prisma";
import { SUPPORT_TOOLS } from "@/lib/support/tools";

/**
 * Unresolved tickets per customer, added up across connected support tools.
 * Each sync stores its counts in Integration.metadata.openTickets.
 */
export async function getOpenTickets(workspaceId: string): Promise<Map<string, number>> {
    const rows = await prisma.integration.findMany({
        where: { workspaceId, provider: { in: [...SUPPORT_TOOLS] }, status: "connected" },
        select: { metadata: true },
    });
    const totals = new Map<string, number>();
    for (const row of rows) {
        const counts = (row.metadata as { openTickets?: Record<string, unknown> } | null)?.openTickets;
        for (const [customerId, count] of Object.entries(counts ?? {})) {
            const n = Number(count);
            if (Number.isFinite(n) && n > 0) totals.set(customerId, (totals.get(customerId) ?? 0) + n);
        }
    }
    return totals;
}
