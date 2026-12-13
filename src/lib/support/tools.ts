/**
 * Zendesk and Intercom: tools Cobrai reads unresolved tickets from.
 * This module talks to their APIs only; it never touches the database.
 */
import { ToolError, toolFailed, toolRequest } from "@/lib/integrations/toolRequest";

export const SUPPORT_TOOLS = ["zendesk", "intercom"] as const;
export type SupportTool = (typeof SUPPORT_TOOLS)[number];
export const SUPPORT_TOOL_NAMES: Record<SupportTool, string> = { zendesk: "Zendesk", intercom: "Intercom" };

export function isSupportTool(value: string): value is SupportTool {
    return (SUPPORT_TOOLS as readonly string[]).includes(value);
}

/** Unresolved tickets per requester email (lower case). */
export type TicketsByEmail = { counts: Map<string, number>; truncated: boolean };

export const MAX_TICKETS = 10_000;
function request(tool: SupportTool, url: string, init?: RequestInit) {
    return toolRequest(SUPPORT_TOOL_NAMES[tool], url, init);
}

function failed(tool: SupportTool, status: number) {
    return toolFailed(SUPPORT_TOOL_NAMES[tool], status, "tickets and users");
}

function bump(counts: Map<string, number>, email: unknown, by = 1) {
    if (typeof email !== "string" || !email.includes("@")) return;
    const key = email.trim().toLowerCase();
    counts.set(key, (counts.get(key) ?? 0) + by);
}

function chunks<T>(items: T[], size: number) {
    const out: T[][] = [];
    for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
    return out;
}

// ---------------------------------------------------------------------------
// Zendesk: OAuth client credentials from the customer's own Admin Center.
// (API tokens stop working on 30 April 2027, so they aren't offered.)

/** The customer's own OAuth client, read with the client credentials grant. */
export type ZendeskClientCredentials = { subdomain: string; clientId: string; clientSecret: string };
/** "Connect Zendesk" through Cobrai's OAuth client; refreshed before each sync (zendeskConnect.ts). */
export type ZendeskOauthCredentials = { subdomain: string; accessToken: string; expiresAt: string };
export type ZendeskCredentials = ZendeskClientCredentials | ZendeskOauthCredentials;

export function isZendeskOauth(credentials: ZendeskCredentials): credentials is ZendeskOauthCredentials {
    return typeof (credentials as ZendeskOauthCredentials).accessToken === "string";
}

/** A bearer token for these credentials. */
function zendeskAccess(credentials: ZendeskCredentials) {
    if (!parseZendeskSubdomain(credentials.subdomain)) throw failed("zendesk", 401);
    return isZendeskOauth(credentials) ? Promise.resolve(credentials.accessToken) : zendeskToken(credentials);
}

/**
 * "acme", "acme.zendesk.com" or a full URL becomes "acme"; anything else null.
 * Our server calls this host, so it can only ever be under zendesk.com.
 */
export function parseZendeskSubdomain(value: unknown): string | null {
    if (typeof value !== "string") return null;
    const match = value.trim().toLowerCase().match(/^(?:https:\/\/)?([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)(?:\.zendesk\.com(?:\/\S*)?)?$/);
    return match?.[1] ?? null;
}

async function zendeskToken({ subdomain, clientId, clientSecret }: ZendeskClientCredentials) {
    const { ok, status, data } = await request("zendesk", `https://${subdomain}.zendesk.com/oauth/tokens`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
            grant_type: "client_credentials",
            client_id: clientId,
            client_secret: clientSecret,
            scope: "read",
            expires_in: 1800,
        }),
    });
    if (status === 429 || status >= 500) throw failed("zendesk", status);
    if (!ok || typeof data?.access_token !== "string") {
        throw new ToolError("Zendesk rejected these details. Check the subdomain, identifier and secret.");
    }
    return data.access_token;
}

function zendeskGet(subdomain: string, token: string, path: string) {
    return request("zendesk", `https://${subdomain}.zendesk.com${path}`, {
        headers: { Authorization: `Bearer ${token}` },
    });
}

function zendeskSearchPath(size: number, after?: string) {
    const params = new URLSearchParams({ query: "status<solved", "filter[type]": "ticket", "page[size]": String(size) });
    if (after) params.set("page[after]", after);
    return `/api/v2/search/export.json?${params}`;
}

/** Throws unless these details can read tickets and users. */
export async function checkZendesk(credentials: ZendeskCredentials) {
    const token = await zendeskAccess(credentials);
    for (const path of [zendeskSearchPath(1), "/api/v2/users.json?page[size]=1"]) {
        const { ok, status } = await zendeskGet(credentials.subdomain, token, path);
        if (!ok) throw failed("zendesk", status);
    }
}

export async function fetchZendeskTickets(credentials: ZendeskCredentials): Promise<TicketsByEmail> {
    const { subdomain } = credentials;
    const token = await zendeskAccess(credentials);
    const byRequester = new Map<string, number>();
    let seen = 0;
    let truncated = false;
    let after: string | undefined;

    for (;;) {
        const { ok, status, data } = await zendeskGet(subdomain, token, zendeskSearchPath(100, after));
        if (!ok) throw failed("zendesk", status);
        const results = Array.isArray(data?.results) ? (data.results as Array<{ requester_id?: unknown }>) : [];
        for (const ticket of results) {
            if (ticket.requester_id == null) continue;
            const id = String(ticket.requester_id);
            byRequester.set(id, (byRequester.get(id) ?? 0) + 1);
        }
        seen += results.length;
        const meta = data?.meta as { has_more?: boolean; after_cursor?: string | null } | undefined;
        if (!meta?.has_more || !meta.after_cursor) break;
        if (seen >= MAX_TICKETS) {
            truncated = true;
            break;
        }
        after = meta.after_cursor;
    }

    const counts = new Map<string, number>();
    for (const ids of chunks([...byRequester.keys()], 100)) {
        const { ok, status, data } = await zendeskGet(subdomain, token, `/api/v2/users/show_many.json?ids=${ids.join(",")}`);
        if (!ok) throw failed("zendesk", status);
        const users = Array.isArray(data?.users) ? (data.users as Array<{ id?: unknown; email?: unknown }>) : [];
        for (const user of users) bump(counts, user.email, byRequester.get(String(user.id)) ?? 0);
    }
    return { counts, truncated };
}

// ---------------------------------------------------------------------------
// Intercom: OAuth. Tokens don't expire; they end when the app is uninstalled.

export type IntercomCredentials = { accessToken: string; host: string };

// A workspace's data lives in one region, and only that host accepts its token.
export const INTERCOM_HOSTS = ["api.intercom.io", "api.eu.intercom.io", "api.au.intercom.io"];
const INTERCOM_VERSION = "2.14";

function intercom(credentials: IntercomCredentials, path: string, body?: unknown) {
    if (!INTERCOM_HOSTS.includes(credentials.host)) throw failed("intercom", 401);
    return request("intercom", `https://${credentials.host}${path}`, {
        method: body ? "POST" : "GET",
        headers: {
            Authorization: `Bearer ${credentials.accessToken}`,
            Accept: "application/json",
            "Content-Type": "application/json",
            "Intercom-Version": INTERCOM_VERSION,
        },
        body: body ? JSON.stringify(body) : undefined,
    });
}

/** Swaps the OAuth code for a token and finds the workspace's region and name. */
export async function connectIntercom(code: string, clientId: string, clientSecret: string) {
    const { ok, data } = await request("intercom", "https://api.intercom.io/auth/eagle/token", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ code, client_id: clientId, client_secret: clientSecret }),
    });
    const accessToken = data?.access_token ?? data?.token;
    if (!ok || typeof accessToken !== "string") throw new ToolError("Intercom didn't complete the connection.");

    for (const host of INTERCOM_HOSTS) {
        const me = await intercom({ accessToken, host }, "/me");
        if (!me.ok) continue;
        const app = me.data?.app as { id_code?: string; name?: string } | undefined;
        return { credentials: { accessToken, host }, accountId: app?.id_code ?? null, accountName: app?.name ?? null };
    }
    throw new ToolError("Intercom didn't accept the new connection.");
}

export async function fetchIntercomTickets(credentials: IntercomCredentials): Promise<TicketsByEmail> {
    const byContact = new Map<string, number>();
    let seen = 0;
    let truncated = false;
    let after: string | undefined;

    for (;;) {
        const { ok, status, data } = await intercom(credentials, "/conversations/search", {
            query: { operator: "AND", value: [{ field: "open", operator: "=", value: true }] },
            pagination: { per_page: 150, ...(after ? { starting_after: after } : {}) },
        });
        if (!ok) throw failed("intercom", status);
        type Conversation = { contacts?: { contacts?: Array<{ id?: unknown }> } };
        const conversations = Array.isArray(data?.conversations) ? (data.conversations as Conversation[]) : [];
        for (const conversation of conversations) {
            // A group conversation counts once, for whoever started it.
            const id = conversation.contacts?.contacts?.[0]?.id;
            if (typeof id === "string") byContact.set(id, (byContact.get(id) ?? 0) + 1);
        }
        seen += conversations.length;
        const next = (data?.pages as { next?: { starting_after?: string } | null } | undefined)?.next?.starting_after;
        if (!next || !conversations.length) break;
        if (seen >= MAX_TICKETS) {
            truncated = true;
            break;
        }
        after = next;
    }

    const counts = new Map<string, number>();
    // Intercom allows 15 ids per lookup.
    for (const ids of chunks([...byContact.keys()], 15)) {
        const { ok, status, data } = await intercom(credentials, "/contacts/search?escape_identity=false", {
            query: { field: "id", operator: "IN", value: ids },
            pagination: { per_page: 50 },
        });
        if (!ok) throw failed("intercom", status);
        const contacts = Array.isArray(data?.data) ? (data.data as Array<{ id?: unknown; email?: unknown }>) : [];
        for (const contact of contacts) bump(counts, contact.email, byContact.get(String(contact.id)) ?? 0);
    }
    return { counts, truncated };
}
