import { NextResponse } from "next/server";
import { timingSafeEqual } from "crypto";
import { prisma } from "@/lib/prisma";
import { runHubSpotSync } from "@/lib/hubspot/runSync";
import { runSalesforceSync } from "@/lib/salesforce/runSync";
import { SALESFORCE_ENABLED } from "@/lib/salesforce/oauth";
import { runDataSync, type DataTool } from "@/lib/support/sync";
import { SUPPORT_TOOLS } from "@/lib/support/tools";
import { USAGE_TOOLS } from "@/lib/usage/tools";
import { syncConnectedStripeWorkspace } from "@/lib/stripe-connect/sync";
import { syncPausedWorkspaceIds } from "@/lib/billing/syncPause";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

// Stop starting new workspaces after this long, so the run ends cleanly
// before maxDuration. Workspaces synced least recently go first, so any left
// over are first in line tomorrow.
const TIME_BUDGET_MS = 240_000;

function isAuthorised(req: Request) {
    const secret = process.env.CRON_SECRET?.trim();
    if (!secret) return false;
    const header = req.headers.get("authorization") || "";
    const received = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
    const a = Buffer.from(received);
    const b = Buffer.from(secret);
    return a.length === b.length && timingSafeEqual(a, b);
}

/*
 * Daily re-sync of every connected Stripe account, then HubSpot (Vercel Cron, see
 * vercel.json). Gives every month an MRR snapshot even when no webhook
 * events arrive.
 */
export async function GET(req: Request) {
    if (!isAuthorised(req)) {
        return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
    }

    const started = Date.now();

    // Trials that ended over a week ago with no plan: no more syncing until they pay.
    const paused = await syncPausedWorkspaceIds();

    // Support tickets and product usage first, so the Stripe and HubSpot syncs below score with
    // today's data. Limited to a third of the run.
    const tools = { total: 0, synced: 0, failed: 0 };
    const toolRows = await prisma.integration.findMany({
        where: { provider: { in: [...SUPPORT_TOOLS, ...USAGE_TOOLS] }, status: "connected", workspace: { demoMode: false } },
        select: { workspaceId: true, provider: true },
        orderBy: { lastSyncedAt: { sort: "asc", nulls: "first" } },
    });
    tools.total = toolRows.length;
    for (const row of toolRows) {
        if (Date.now() - started > TIME_BUDGET_MS / 3) break;
        if (paused.has(row.workspaceId)) continue;
        try {
            await runDataSync(row.workspaceId, row.provider as DataTool);
            tools.synced += 1;
        } catch (error) {
            console.error(`[cron/stripe-sync] ${row.provider} for workspace ${row.workspaceId} failed:`, error);
            tools.failed += 1;
        }
    }

    const workspaces = await prisma.workspace.findMany({
        // Includes demo workspaces whose first sync failed; a good one ends demo mode.
        where: { stripeAccountId: { not: null } },
        select: { id: true },
        orderBy: { stripeLastSyncedAt: { sort: "asc", nulls: "first" } },
    });

    const results: Array<{ workspaceId: string; ok: boolean; error?: string; totalMrrMinor?: number }> = [];

    for (const ws of workspaces) {
        if (Date.now() - started > TIME_BUDGET_MS) break;
        if (paused.has(ws.id)) continue;
        try {
            const r = await syncConnectedStripeWorkspace(ws.id);
            results.push({ workspaceId: ws.id, ok: true, totalMrrMinor: r.totalMrrMinor });
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            console.error(`[cron/stripe-sync] workspace ${ws.id} failed:`, error);
            results.push({ workspaceId: ws.id, ok: false, error: message });
            await prisma.integration
                .updateMany({
                    where: { workspaceId: ws.id, provider: "stripe" },
                    data: { lastSyncError: message.slice(0, 500) },
                })
                .catch(() => undefined);
        }
    }

    // HubSpot shares this run (and what's left of its time) so it needs no cron
    // of its own. Never-synced and least recently synced first.
    const hubspot = { total: 0, synced: 0, failed: 0 };
    const hubspotRows = await prisma.integration.findMany({
        where: { provider: "hubspot", status: "connected" },
        select: { workspaceId: true },
        orderBy: { lastSyncedAt: { sort: "asc", nulls: "first" } },
    });
    hubspot.total = hubspotRows.length;
    for (const row of hubspotRows) {
        if (Date.now() - started > TIME_BUDGET_MS) break;
        if (paused.has(row.workspaceId)) continue;
        try {
            await runHubSpotSync(row.workspaceId);
            hubspot.synced += 1;
        } catch (error) {
            console.error(`[cron/stripe-sync] HubSpot for workspace ${row.workspaceId} failed:`, error);
            hubspot.failed += 1;
        }
    }

    // Salesforce the same way, after HubSpot.
    const salesforce = { total: 0, synced: 0, failed: 0 };
    const salesforceRows = !SALESFORCE_ENABLED ? [] : await prisma.integration.findMany({
        where: { provider: "salesforce", status: "connected" },
        select: { workspaceId: true },
        orderBy: { lastSyncedAt: { sort: "asc", nulls: "first" } },
    });
    salesforce.total = salesforceRows.length;
    for (const row of salesforceRows) {
        if (Date.now() - started > TIME_BUDGET_MS) break;
        if (paused.has(row.workspaceId)) continue;
        try {
            await runSalesforceSync(row.workspaceId);
            salesforce.synced += 1;
        } catch {
            // runSalesforceSync logs and records the reason on the card.
            salesforce.failed += 1;
        }
    }

    return NextResponse.json({
        ok: true,
        paused: paused.size,
        tools,
        hubspot,
        salesforce,
        total: workspaces.length,
        synced: results.filter((r) => r.ok).length,
        failed: results.filter((r) => !r.ok).length,
        skipped: workspaces.length - results.length,
        results,
    });
}
