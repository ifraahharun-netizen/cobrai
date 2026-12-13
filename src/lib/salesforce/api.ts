/**
 * Salesforce REST API: the OAuth token exchange and reading accounts.
 * This module never touches the database.
 */
import { ToolError, toolRequest } from "@/lib/integrations/toolRequest";
import { type CrmAccount, toDateOrNull } from "@/lib/crm/account";

// Production orgs and My Domain logins both start here.
export const SALESFORCE_LOGIN = "https://login.salesforce.com";
const API_VERSION = "v62.0";
/** Accounts read per sync, most recently changed first. */
export const MAX_ACCOUNTS = 2000;

/** Stored encrypted in Integration.accessTokenEnc. */
export type SalesforceCredentials = { accessToken: string; instanceUrl: string };

/** Salesforce needs the user to connect again: the saved login stopped working. */
export class SalesforceReconnectError extends ToolError {
    constructor(message = "Salesforce no longer accepts Cobrai's saved login. Disconnect and connect it again.") {
        super(message);
        this.name = "SalesforceReconnectError";
    }
}

/**
 * The org's own API host, e.g. https://acme.my.salesforce.com, or null.
 * Our server sends the token there, so it can only be a Salesforce host.
 */
export function parseInstanceUrl(value: unknown): string | null {
    if (typeof value !== "string") return null;
    let url: URL;
    try {
        url = new URL(value);
    } catch {
        return null;
    }
    const host = url.hostname.toLowerCase();
    if (url.protocol !== "https:" || url.port || url.username || url.password) return null;
    if (!/^[a-z0-9.-]+\.(salesforce\.com|force\.com)$/.test(host)) return null;
    return `https://${host}`;
}

type TokenResponse = { accessToken: string; refreshToken: string | null; instanceUrl: string | null };

async function tokenRequest(params: Record<string, string>): Promise<TokenResponse | null> {
    const { ok, data } = await toolRequest("Salesforce", `${SALESFORCE_LOGIN}/services/oauth2/token`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
        body: new URLSearchParams(params).toString(),
    });
    if (!ok || typeof data?.access_token !== "string") {
        // Never log the response: it can hold tokens.
        console.error("[salesforce] token request failed:", typeof data?.error === "string" ? data.error : "no detail");
        return null;
    }
    return {
        accessToken: data.access_token,
        refreshToken: typeof data.refresh_token === "string" ? data.refresh_token : null,
        instanceUrl: parseInstanceUrl(data.instance_url),
    };
}

export async function exchangeSalesforceCode(args: {
    code: string;
    codeVerifier: string;
    clientId: string;
    clientSecret: string;
    redirectUri: string;
}) {
    const tokens = await tokenRequest({
        grant_type: "authorization_code",
        code: args.code,
        code_verifier: args.codeVerifier,
        client_id: args.clientId,
        client_secret: args.clientSecret,
        redirect_uri: args.redirectUri,
    });
    if (!tokens?.instanceUrl) throw new ToolError("Salesforce didn't complete the connection.");
    if (!tokens.refreshToken) {
        throw new ToolError("Salesforce didn't allow offline access. The app needs the refresh_token scope.");
    }
    return { refreshToken: tokens.refreshToken, credentials: { accessToken: tokens.accessToken, instanceUrl: tokens.instanceUrl } };
}

/** A new access token from the refresh token. Salesforce may rotate the refresh token too. */
export async function refreshSalesforceToken(refreshToken: string, clientId: string, clientSecret: string) {
    const tokens = await tokenRequest({
        grant_type: "refresh_token",
        refresh_token: refreshToken,
        client_id: clientId,
        client_secret: clientSecret,
    });
    if (!tokens) throw new SalesforceReconnectError();
    return tokens;
}

/** Best effort: tells Salesforce to forget the token when disconnecting. */
export async function revokeSalesforceToken(token: string) {
    try {
        await toolRequest("Salesforce", `${SALESFORCE_LOGIN}/services/oauth2/revoke`, {
            method: "POST",
            headers: { "Content-Type": "application/x-www-form-urlencoded" },
            body: new URLSearchParams({ token }).toString(),
        });
    } catch {
        // Disconnecting in Cobrai still works.
    }
}

function salesforceError(status: number, data: unknown): ToolError {
    const code = Array.isArray(data) ? (data[0] as { errorCode?: unknown } | undefined)?.errorCode : undefined;
    if (status === 401) return new SalesforceReconnectError();
    if (code === "API_DISABLED_FOR_ORG" || code === "API_CURRENTLY_DISABLED") {
        return new ToolError("Salesforce didn't allow API access. Your Salesforce edition and user need API access.");
    }
    if (status === 403) return new ToolError("Salesforce didn't give permission to read accounts.");
    if (code === "REQUEST_LIMIT_EXCEEDED") return new ToolError("Salesforce's daily API limit is used up. Cobrai will try again later.");
    return new ToolError(`Salesforce returned an error (${status}). Try again in a few minutes.`);
}

/** GET on the org's API. Throws SalesforceReconnectError on 401 so the caller can refresh. */
async function get(credentials: SalesforceCredentials, path: string) {
    const instanceUrl = parseInstanceUrl(credentials.instanceUrl);
    if (!instanceUrl || !path.startsWith("/services/data/")) throw new SalesforceReconnectError();
    const { ok, status, data } = await toolRequest("Salesforce", `${instanceUrl}${path}`, {
        headers: { Authorization: `Bearer ${credentials.accessToken}`, Accept: "application/json" },
    });
    if (!ok) throw salesforceError(status, data);
    return data ?? {};
}

function soql(query: string) {
    return `/services/data/${API_VERSION}/query?q=${encodeURIComponent(query)}`;
}

/** The connected org's id and name; also proves the token can use the API. */
export async function salesforceOrg(credentials: SalesforceCredentials) {
    const data = await get(credentials, soql("SELECT Id, Name FROM Organization LIMIT 1"));
    const org = (Array.isArray(data.records) ? data.records[0] : null) as { Id?: unknown; Name?: unknown } | null;
    return {
        id: typeof org?.Id === "string" ? org.Id : null,
        name: typeof org?.Name === "string" ? org.Name : null,
    };
}

/** "https://www.Acme.com/about" becomes "acme.com"; HubSpot stores domains the same way. */
export function websiteDomain(value: unknown): string | null {
    if (typeof value !== "string") return null;
    const host = value.trim().toLowerCase().replace(/^[a-z]+:\/\//, "").replace(/^www\./, "").split(/[/:?#\s]/)[0];
    return host && host.includes(".") ? host : null;
}

type SalesforceAccount = {
    Id?: unknown;
    Name?: unknown;
    Website?: unknown;
    Type?: unknown;
    CreatedDate?: unknown;
    LastModifiedDate?: unknown;
    LastActivityDate?: unknown;
};

function str(value: unknown) {
    return typeof value === "string" ? value : null;
}

function latest(...dates: Array<Date | null>) {
    const times = dates.filter((d): d is Date => d !== null).map((d) => d.getTime());
    return times.length ? new Date(Math.max(...times)) : null;
}

export function toCrmAccount(record: SalesforceAccount): CrmAccount | null {
    const id = str(record.Id);
    if (!id) return null;
    return {
        externalId: id,
        name: str(record.Name) ?? "",
        domain: websiteDomain(record.Website),
        stage: str(record.Type),
        createdAt: toDateOrNull(str(record.CreatedDate)),
        // The last logged call, email or meeting, or the last edit to the record.
        activityAt: latest(toDateOrNull(str(record.LastActivityDate)), toDateOrNull(str(record.LastModifiedDate))),
        // Salesforce's AnnualRevenue is the company's own revenue, not what it
        // pays: there is no MRR to take from an account.
        estimatedMrrMajor: null,
    };
}

/** Up to MAX_ACCOUNTS accounts, most recently changed first. */
export async function fetchSalesforceAccounts(credentials: SalesforceCredentials) {
    const accounts: CrmAccount[] = [];
    let path: string | null = soql(
        "SELECT Id, Name, Website, Type, CreatedDate, LastModifiedDate, LastActivityDate FROM Account " +
            `ORDER BY LastModifiedDate DESC LIMIT ${MAX_ACCOUNTS + 1}`
    );
    while (path) {
        const data = await get(credentials, path);
        for (const record of Array.isArray(data.records) ? (data.records as SalesforceAccount[]) : []) {
            const account = toCrmAccount(record);
            if (account) accounts.push(account);
        }
        path = data.done === false && typeof data.nextRecordsUrl === "string" ? data.nextRecordsUrl : null;
    }
    return { accounts: accounts.slice(0, MAX_ACCOUNTS), truncated: accounts.length > MAX_ACCOUNTS };
}
