
import { prisma } from "@/lib/prisma";
import { type CrmAccount, toDateOrNull } from "@/lib/crm/account";
import { upsertCrmAccounts } from "@/lib/crm/upsertAccounts";
import { HubSpotReconnectError } from "@/lib/hubspot/tokens";

type HubSpotCompany = {
    id: string;
    properties?: {
        name?: string | null;
        domain?: string | null;
        lifecyclestage?: string | null;
        createdate?: string | null;
        hs_lastmodifieddate?: string | null;
        annualrevenue?: string | null;
        numberofemployees?: string | null;
    };
};

/** HubSpot accepted the token but won't let it read companies. */
export class HubSpotPermissionError extends Error {
    constructor() {
        super("HubSpot needs permission to read companies. Disconnect and connect it again.");
        this.name = "HubSpotPermissionError";
    }
}

/** HubSpot answered a request with an error; message is HubSpot's own. */
export class HubSpotApiError extends Error {
    constructor(readonly status: number, hubspotMessage?: unknown) {
        const detail = typeof hubspotMessage === "string" ? ` ${hubspotMessage.slice(0, 200)}` : "";
        super(`HubSpot returned an error (${status}).${detail}`);
        this.name = "HubSpotApiError";
    }
}

function toNumberOrZero(value?: string | null) {
    if (!value) return 0;
    const n = Number(value);
    return Number.isFinite(n) ? n : 0;
}

async function fetchHubSpotCompanies(accessToken: string): Promise<HubSpotCompany[]> {
    const out: HubSpotCompany[] = [];
    let after: string | undefined;
    let loops = 0;

    while (loops < 5) {
        const url = new URL("https://api.hubapi.com/crm/v3/objects/companies");
        url.searchParams.set("limit", "100");
        url.searchParams.set(
            "properties",
            [
                "name",
                "domain",
                "lifecyclestage",
                "createdate",
                "hs_lastmodifieddate",
                "annualrevenue",
                "numberofemployees",
            ].join(",")
        );

        if (after) {
            url.searchParams.set("after", after);
        }

        const res = await fetch(url.toString(), {
            method: "GET",
            headers: {
                Authorization: `Bearer ${accessToken}`,
                "Content-Type": "application/json",
            },
            cache: "no-store",
        });

        if (res.status === 401) {
            throw new HubSpotReconnectError("HubSpot rejected Cobrai's saved login. Disconnect and connect HubSpot again.");
        }
        if (res.status === 403) throw new HubSpotPermissionError();

        const data = await res.json().catch(() => null);

        if (!res.ok) throw new HubSpotApiError(res.status, data?.message);

        const results = Array.isArray(data?.results) ? data.results : [];
        out.push(...results);

        after = data?.paging?.next?.after;
        if (!after) break;

        loops += 1;
    }

    return out;
}

/** HubSpot's own sample company, added to every new HubSpot account. */
export function isHubSpotSampleCompany(company: { properties?: { domain?: string | null } | null }) {
    const domain = String(company.properties?.domain || "")
        .trim()
        .toLowerCase()
        .replace(/^https?:\/\//, "")
        .replace(/^www\./, "")
        .replace(/\/.*$/, "");
    return domain === "hubspot.com";
}

export async function syncHubSpotWorkspace(args: {
    workspaceId: string;
    accessToken: string;
}) {
    const { workspaceId, accessToken } = args;
    // Every new HubSpot account comes with a sample company for HubSpot itself
    // (domain hubspot.com). It isn't a customer, so it isn't synced.
    const companies = (await fetchHubSpotCompanies(accessToken)).filter((company) => !isHubSpotSampleCompany(company));

    const accounts: CrmAccount[] = companies.map((company) => {
        const props = company.properties || {};
        const annualRevenue = toNumberOrZero(props.annualrevenue);
        return {
            externalId: String(company.id),
            name: props.name || "",
            domain: (props.domain || "").trim() || null,
            stage: props.lifecyclestage || null,
            createdAt: toDateOrNull(props.createdate),
            activityAt: toDateOrNull(props.hs_lastmodifieddate),
            // HubSpot's annualrevenue is major units and only an estimate,
            // used for customers with no Stripe billing.
            estimatedMrrMajor: annualRevenue > 0 ? Math.round(annualRevenue / 12) : 0,
        };
    });

    const { ok, synced, created, updated, risksUpdated } = await upsertCrmAccounts(workspaceId, accounts, {
        fallbackName: (id) => `HubSpot Company ${id}`,
        findLinked: (hubspotCompanyId) =>
            prisma.customer.findFirst({
                where: { workspaceId, hubspotCompanyId },
                select: { id: true, stripeCustomerId: true, hubspotCompanyId: true, mrr: true },
            }),
        linkFields: (hubspotCompanyId) => ({ hubspotCompanyId }),
        ownedElsewhere: (customer) => Boolean(customer.stripeCustomerId),
    });
    return { ok, synced, created, updated, risksUpdated };
}
