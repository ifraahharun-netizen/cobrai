import { prisma } from "@/lib/prisma";
import type { CustomerUsage } from "@/lib/usage/summary";
import { USAGE_TOOLS } from "@/lib/usage/tools";

/** Usage older than this says nothing about today, so it's treated as unknown. */
export const USAGE_MAX_AGE_MS = 3 * 86_400_000;

export function readUsage(metadata: unknown): Record<string, CustomerUsage> {
    const usage = (metadata as { usage?: unknown } | null)?.usage;
    return usage && typeof usage === "object" && !Array.isArray(usage) ? (usage as Record<string, CustomerUsage>) : {};
}

/**
 * Current product usage per customer. With both tools connected, the one that
 * saw the customer on more days wins (they can count the same visit twice).
 */
export async function getUsage(workspaceId: string): Promise<Map<string, CustomerUsage>> {
    const rows = await prisma.integration.findMany({
        where: {
            workspaceId,
            provider: { in: [...USAGE_TOOLS] },
            status: "connected",
            lastSyncedAt: { gte: new Date(Date.now() - USAGE_MAX_AGE_MS) },
        },
        select: { metadata: true },
    });
    const out = new Map<string, CustomerUsage>();
    for (const row of rows) {
        for (const [id, usage] of Object.entries(readUsage(row.metadata))) {
            const other = out.get(id);
            if (!other || usage.activeDays30d > other.activeDays30d) out.set(id, usage);
        }
    }
    return out;
}
