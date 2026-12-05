/**
 * Sends newly at-risk accounts to the workspace's connected alert tools.
 * Integration.metadata.alertedIds lists the at-risk accounts already sent, so
 * each is sent once, and again only if it recovers and becomes at risk later.
 */
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { decrypt } from "@/lib/crypto";
import { AT_RISK_THRESHOLD } from "@/lib/risk/thresholds";
import {
    ALERT_TOOLS,
    AlertDeliveryError,
    postToWebhook,
    slackAlertMessage,
    zapierAlertPayload,
    type AlertTool,
    type RiskAlert,
} from "@/lib/integrations/alertTools";

// Zapier gets one request per account; any over this go out on the next run.
const ZAPIER_MAX_PER_RUN = 25;

export function appBaseUrl() {
    return (process.env.NEXT_PUBLIC_APP_URL || process.env.APP_URL || "https://cobrai.uk").replace(/\/$/, "");
}

function alertedIds(metadata: unknown): string[] {
    const ids = (metadata as { alertedIds?: unknown } | null)?.alertedIds;
    return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string") : [];
}

export function currentRiskIds(workspaceId: string) {
    return prisma.accountRisk
        .findMany({
            where: { workspaceId, isDemo: false, riskScore: { gte: AT_RISK_THRESHOLD } },
            select: { id: true },
        })
        .then((rows) => rows.map((r) => r.id));
}

async function deliver(tool: AlertTool, webhookUrl: string, alerts: RiskAlert[]) {
    const sent: string[] = [];
    try {
        if (tool === "slack") {
            await postToWebhook(tool, webhookUrl, slackAlertMessage(alerts));
            sent.push(...alerts.map((a) => a.accountId));
        } else {
            for (const alert of alerts.slice(0, ZAPIER_MAX_PER_RUN)) {
                await postToWebhook(tool, webhookUrl, zapierAlertPayload(alert));
                sent.push(alert.accountId);
            }
        }
        return { sent, error: null };
    } catch (error) {
        return { sent, error: error instanceof AlertDeliveryError ? error.message : "Could not send the alert." };
    }
}

/** Never throws: a failed alert must not fail the sync that triggered it. */
export async function sendRiskAlerts(workspaceId: string) {
    try {
        const tools = await prisma.integration.findMany({
            where: { workspaceId, provider: { in: [...ALERT_TOOLS] }, status: "connected", accessTokenEnc: { not: null } },
            select: { id: true, provider: true, accessTokenEnc: true, metadata: true, updatedAt: true },
        });
        if (!tools.length) return;

        const [workspace, risks] = await Promise.all([
            prisma.workspace.findUnique({ where: { id: workspaceId }, select: { currency: true, demoMode: true } }),
            prisma.accountRisk.findMany({
                where: { workspaceId, isDemo: false, riskScore: { gte: AT_RISK_THRESHOLD } },
                orderBy: { riskScore: "desc" },
                include: { customer: { select: { currency: true } } },
            }),
        ]);
        if (!workspace || workspace.demoMode) return;

        const base = appBaseUrl();
        const currentIds = risks.map((r) => r.id);

        for (const tool of tools) {
            const already = alertedIds(tool.metadata);
            const alerts: RiskAlert[] = risks
                .filter((r) => !already.includes(r.id))
                .map((r) => ({
                    accountId: r.id,
                    customerId: r.customerId,
                    company: r.companyName,
                    riskScore: r.riskScore,
                    reason: r.reasonLabel,
                    mrr: r.mrr,
                    currency: r.customer?.currency || workspace.currency || "GBP",
                    url: `${base}/dashboard/accounts-at-risk/${r.id}`,
                }));
            const stillAlerted = already.filter((id) => currentIds.includes(id));
            if (!alerts.length && stillAlerted.length === already.length) continue;

            // Claim these accounts before sending, so two syncs finishing
            // together can't both send them. updatedAt changes on every write.
            const claimed = await prisma.integration.updateMany({
                where: { id: tool.id, updatedAt: tool.updatedAt, status: "connected" },
                data: { metadata: { alertedIds: currentIds } as Prisma.JsonObject },
            });
            if (claimed.count !== 1 || !alerts.length) continue;

            let webhookUrl: string;
            try {
                webhookUrl = decrypt(tool.accessTokenEnc!);
            } catch {
                webhookUrl = "";
            }
            const { sent, error } = await deliver(tool.provider as AlertTool, webhookUrl, alerts);

            // status guard: it may have been disconnected while sending.
            await prisma.integration.updateMany({
                where: { id: tool.id, status: "connected" },
                data: {
                    metadata: { alertedIds: [...stillAlerted, ...sent] } as Prisma.JsonObject,
                    lastSyncError: error,
                    ...(sent.length ? { lastSyncedAt: new Date() } : {}),
                },
            });
        }
    } catch (error) {
        console.error(`[risk-alerts] failed for workspace ${workspaceId}:`, error);
    }
}
