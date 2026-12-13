/**
 * Brings CRM accounts (HubSpot companies, Salesforce accounts) into Cobrai as
 * customers, with a risk score from their last activity and open tickets.
 */
import { prisma } from "@/lib/prisma";
import { supportTicketImpact } from "@/lib/risk/computeRiskScore";
import { getOpenTickets } from "@/lib/support/openTickets";
import { getUsage } from "@/lib/usage/current";
import type { CrmAccount } from "@/lib/crm/account";

type LinkedCustomer = { id: string; stripeCustomerId: string | null; hubspotCompanyId: string | null; mrr: number };

export type CrmSource = {
    /** Name for an account that has none. */
    fallbackName: (externalId: string) => string;
    /** The customer already linked to this account, if any. */
    findLinked: (externalId: string) => Promise<LinkedCustomer | null>;
    /** Fields that link a customer to this account. */
    linkFields: (externalId: string) => { hubspotCompanyId?: string };
    /** Another source owns this customer's MRR, status and risk: only link it. */
    ownedElsewhere: (customer: LinkedCustomer) => boolean;
};

const CUSTOMER_SELECT = { id: true, stripeCustomerId: true, hubspotCompanyId: true, mrr: true } as const;

function withSupportTickets(risk: ReturnType<typeof deriveRiskFromLastActivity>, tickets: number) {
    const score = Math.min(100, risk.riskScore + supportTicketImpact(tickets));
    return { ...risk, riskScore: score, churnRisk: score, healthScore: 100 - score };
}

function deriveRiskFromLastActivity(lastActiveAt: Date | null, source: "CRM" | "product") {
    const reasonKey = (active: boolean) =>
        source === "product" ? (active ? "active" : "inactive") : active ? "crm_active" : "crm_inactive";

    if (!lastActiveAt) {
        return {
            riskScore: 55,
            churnRisk: 55,
            healthScore: 45,
            status: "watch",
            reasonKey: reasonKey(false),
            reasonLabel: `No recent ${source} activity`,
        };
    }

    const days = Math.floor((Date.now() - lastActiveAt.getTime()) / 86400000);

    if (days >= 60) {
        return {
            riskScore: 82,
            churnRisk: 82,
            healthScore: 18,
            status: "at_risk",
            reasonKey: reasonKey(false),
            reasonLabel: `No recent ${source} activity in ${days} days`,
        };
    }
    if (days >= 30) {
        return {
            riskScore: 68,
            churnRisk: 68,
            healthScore: 32,
            status: "watch",
            reasonKey: reasonKey(false),
            reasonLabel: `No recent ${source} activity in ${days} days`,
        };
    }
    if (days >= 14) {
        return {
            riskScore: 52,
            churnRisk: 52,
            healthScore: 48,
            status: "watch",
            reasonKey: reasonKey(false),
            reasonLabel: `Low recent ${source} activity (${days} days)`,
        };
    }
    return {
        riskScore: 24,
        churnRisk: 24,
        healthScore: 76,
        status: "active",
        reasonKey: reasonKey(true),
        reasonLabel: `Recent ${source} activity detected`,
    };
}

/**
 * Creates or updates a customer for each account. Returns counts, and which
 * customer each account ended up linked to.
 */
export async function upsertCrmAccounts(workspaceId: string, accounts: CrmAccount[], source: CrmSource) {
    const [openTickets, usage] = await Promise.all([getOpenTickets(workspaceId), getUsage(workspaceId)]);

    let synced = 0;
    let created = 0;
    let updated = 0;
    let risksUpdated = 0;
    const linked = new Map<string, string>();

    for (const account of accounts) {
        const { externalId, domain, stage } = account;
        const name = account.name.trim() || source.fallbackName(externalId);
        const createdAt = account.createdAt || new Date();
        const crmActiveAt = account.activityAt || account.createdAt || null;

        let customer = await source.findLinked(externalId);
        if (!customer) {
            customer = await prisma.customer.findFirst({
                where: {
                    workspaceId,
                    isDemo: false,
                    OR: domain
                        ? [
                            { name: { equals: name, mode: "insensitive" } },
                            { website: { equals: domain, mode: "insensitive" } },
                        ]
                        : [{ name: { equals: name, mode: "insensitive" } }],
                },
                select: CUSTOMER_SELECT,
            });
        }

        // Real product activity beats the CRM record's last change.
        const customerUsage = customer ? usage.get(customer.id) : undefined;
        const lastActiveAt = customerUsage ? new Date(customerUsage.lastActiveAt) : crmActiveAt;
        const activityRisk = deriveRiskFromLastActivity(lastActiveAt, customerUsage ? "product" : "CRM");
        const derived = withSupportTickets(activityRisk, customer ? openTickets.get(customer.id) ?? 0 : 0);

        // Customer.mrr is MINOR units, AccountRisk.mrr is MAJOR.
        const mrrMajor =
            account.estimatedMrrMajor ?? (customer ? Math.round(customer.mrr / 100) : 0);

        if (customer && source.ownedElsewhere(customer)) {
            // Billed through Stripe (or kept by another CRM): MRR, status and
            // risk come from there. Only link the CRM record and copy CRM fields.
            await prisma.customer.update({
                where: { id: customer.id },
                // An empty CRM field never wipes what the customer already has.
                data: { website: domain ?? undefined, plan: stage ?? undefined, ...source.linkFields(externalId) },
            });
            updated += 1;
        } else if (customer) {
            await prisma.customer.update({
                where: { id: customer.id },
                data: {
                    name,
                    website: domain,
                    plan: stage,
                    ...source.linkFields(externalId),
                    lastActiveAt,
                    ...(account.estimatedMrrMajor !== null ? { mrr: account.estimatedMrrMajor * 100 } : {}),
                    churnRisk: derived.churnRisk,
                    riskScore: derived.riskScore,
                    healthScore: derived.healthScore,
                    status: derived.status,
                },
            });
            updated += 1;

            const existingRisk = await prisma.accountRisk.findFirst({
                where: { workspaceId, customerId: customer.id, isDemo: false },
                select: { id: true },
                orderBy: { updatedAt: "desc" },
            });

            if (derived.riskScore >= 45) {
                const riskData = {
                    workspaceId,
                    customerId: customer.id,
                    companyName: name,
                    riskScore: derived.riskScore,
                    reasonKey: derived.reasonKey,
                    reasonLabel: derived.reasonLabel,
                    mrr: mrrMajor,
                };
                if (existingRisk) {
                    await prisma.accountRisk.update({ where: { id: existingRisk.id }, data: riskData });
                } else {
                    await prisma.accountRisk.create({ data: riskData });
                }
                risksUpdated += 1;
            } else if (existingRisk) {
                // Active again: it no longer belongs on the at-risk list.
                await prisma.accountRisk.deleteMany({
                    where: { workspaceId, customerId: customer.id, isDemo: false },
                });
            }
        } else {
            customer = await prisma.customer.create({
                data: {
                    workspaceId,
                    name,
                    email: null,
                    website: domain,
                    plan: stage,
                    seats: 1,
                    mrr: mrrMajor * 100,
                    churnRisk: derived.churnRisk,
                    riskScore: derived.riskScore,
                    healthScore: derived.healthScore,
                    lastActiveAt,
                    createdAt,
                    customerSince: createdAt,
                    ...source.linkFields(externalId),
                    status: derived.status,
                },
                select: CUSTOMER_SELECT,
            });
            created += 1;

            if (derived.riskScore >= 45) {
                await prisma.accountRisk.create({
                    data: {
                        workspaceId,
                        customerId: customer.id,
                        companyName: name,
                        riskScore: derived.riskScore,
                        reasonKey: derived.reasonKey,
                        reasonLabel: derived.reasonLabel,
                        mrr: mrrMajor,
                    },
                });
                risksUpdated += 1;
            }
        }

        linked.set(externalId, customer.id);
        synced += 1;
    }

    return { ok: true, synced, created, updated, risksUpdated, linked };
}
